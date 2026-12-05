import 'dart:math' as math;

import 'package:harness/shared/theme/app_icons.dart';
import 'package:flutter/material.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:window_manager/window_manager.dart';

import '../core/runtime_platform.dart';
import '../shortcuts/app_keymap.dart' show KeymapComposer;
import '../shared/theme/app_pane_icon.dart';
import '../core/test_run.dart';
import '../core/windows_status_tray.dart' show quitHarness;
import '../screens/swarm_menu_bus.dart';
import '../shared/theme/app_theme.dart' as grid;
import '../shared/widgets/app_menu.dart';
import 'engine_identity.dart';
import 'transient_menus.dart';
import '../shared/widgets/app_icon_button.dart';
import 'terminal_edit_actions.dart';

/// Runs one app-menu action — the same strings the macOS application menu
/// reports over `harness/app_menu`, handled once in
/// `_RootShellState.runAppMenuAction`.
typedef AppMenuActionHandler = Future<void> Function(String action);

/// Where the app-menu actions go when the widget drawing them has no shell in
/// reach. The shell installs its switch here at startup; the compact bar in the
/// workspace tab strip (a child of the workspace screen, not of the shell's own
/// Column) dispatches through it, so one switch still serves every surface —
/// AppKit's menu bar, the Linux strip and the Windows button. Cleared when the
/// shell goes away; null in a test that never mounted one.
AppMenuActionHandler? appMenuActionSink;

/// The compact button's natural width: 8px of padding on each side plus its
/// 16px glyph. The tab strip reserves at least this much, because two cells of
/// the 13px bar font are narrower than it on Windows — and a narrower slot does
/// not overflow, it squashes the glyph silently (10px at a 26px slot, nothing
/// at 16).
const double appMenuButtonWidth = 32;

/// The app's commands as an in-window menu bar.
///
/// On macOS the commands live in the native menu bar: the application menu's
/// own rows and View's font rows are installed in MainFlutterWindow.swift,
/// and File, Edit's Find rows, View's workspace rows and History are built by
/// SwarmTitlebar.swift from the `harness/swarm_tabs` payloads.
///
/// Linux and Windows have no native menu bar to hand any of that to, so this
/// widget draws the same menus itself. Two shapes, one set of rows:
///
/// - **Linux: the strip** ([compact] false). On GNOME it IS the title bar, so it
///   carries the menus, the drag area and the window buttons; under a window
///   manager's own caption it is a 30px strip of menus. [LinuxTitleBar] says
///   which. Windows used to draw this strip too, under its OS caption; it no
///   longer does (desktop/design/windows-app-menu.md). The shell still mounts
///   it on Windows for the screens that have no tab strip — sign-in, setup, the
///   tour — and the workspace's tab strip draws the compact bar instead.
/// - **Windows: [compact]**, one ☰ whose panel groups the same seven menus. The
///   button lives at the left of the workspace tab strip, the row the window's
///   own controls sit in, because two stacked bars was the legacy shape.
///
/// Either way the state comes off [SwarmMenuBus] (what Swift would have
/// received), the rows dispatch back through the same handler the macOS channel
/// delivers to, and the application-menu commands fire the same action strings
/// through [onAction] or [appMenuActionSink].
///
/// The tab strip and the title-bar buttons are not here: on Linux and Windows Flutter
/// draws those itself, as it does anywhere AppKit is not drawing them. Two
/// standard menus are deliberately not mirrored row for row: Windows adds
/// Edit's clipboard roles so they can reach the focused field or terminal;
/// Linux keeps its Find rows, and Window carries the two rows this app can
/// act on itself. Each row shows the shortcut the keymap gives its action,
/// which is where macOS takes its key equivalents from too. On macOS and in a browser this renders nothing; [visible] exists so a widget
/// test can force the bar on without caring which OS the host is. Widget
/// tests at large keep the bar off by default: it is window chrome — on macOS
/// it costs the layout nothing at all — and pane-geometry assertions should
/// not depend on whether a Linux build is drawing it. Windows keeps its native
/// caption (spec §2.9): the compact button is drawn by the workspace's tab
/// strip there, not by this widget's default visibility.
/// Who draws the Linux window's title bar — decided by the runner
/// (`my_application.cc`) and handed over as `HARNESS_LINUX_TITLE_BAR`.
enum LinuxTitleBar {
  /// GNOME: no GTK caption; this bar is the title bar, window buttons and all.
  flutter,

  /// A tiling compositor: no title bar anywhere, nor buttons to draw.
  none,

  /// A window manager's own caption sits above this bar.
  native;

  static LinuxTitleBar get current =>
      switch (RuntimePlatform.environment['HARNESS_LINUX_TITLE_BAR']) {
        'flutter' => flutter,
        'none' => none,
        _ => native,
      };
}

/// The workspace's own controls for the right end of the Linux title bar —
/// search, notifications, Store — which the workspace draws in its tab strip
/// everywhere else. The workspace installs a builder while it is on screen and
/// [refresh]es after each of its builds, so the bar redraws with it.
class LinuxTitleBarActions extends ChangeNotifier {
  Object? _owner;
  WidgetBuilder? _builder;

  WidgetBuilder? get builder => _builder;

  void attach(Object owner, WidgetBuilder builder) {
    _owner = owner;
    _builder = builder;
    notifyListeners();
  }

  void detach(Object owner) {
    if (!identical(_owner, owner)) return;
    _owner = null;
    _builder = null;
    notifyListeners();
  }

  void refresh() => notifyListeners();
}

final linuxTitleBarActions = LinuxTitleBarActions();

enum EditMenuTarget { textField, terminal, none }

class InWindowMenuBar extends StatefulWidget {
  const InWindowMenuBar({
    super.key,
    this.onAction,
    this.state,
    this.visible,
    this.onQuit,
    this.compact = false,
  });

  /// Where a row's app-menu action goes. Omitted by the compact bar: it is
  /// built by the workspace's tab strip, which has no handle on the shell, so
  /// it falls back to [appMenuActionSink].
  final AppMenuActionHandler? onAction;

  /// One ☰ and a sectioned panel instead of the strip. Windows uses this now
  /// that its menu row is gone (desktop/design/windows-app-menu.md).
  final bool compact;

  /// How Quit Harness quits: the platform's own path unless a test passes
  /// its own.
  final Future<void> Function()? onQuit;

  /// The swarm-menu state to draw; defaults to the shared bus's. A test seams
  /// its own in rather than touching the singleton.
  final SwarmMenuState? state;

  /// Force the bar on or off; defaults to following the host platform.
  final bool? visible;

  @override
  State<InWindowMenuBar> createState() => _InWindowMenuBarState();
}

class _InWindowMenuBarState extends State<InWindowMenuBar> {
  final _controllers = <String, MenuController>{};

  final _nativeMenuReleases = <MenuController, VoidCallback>{};
  MenuController? _openMenu;
  FocusNode? _editFocus;

  bool get _windows =>
      !kIsWeb && defaultTargetPlatform == TargetPlatform.windows;

  EditableTextState? _editable(FocusNode? focus) {
    final context = focus?.context;
    if (context == null || !context.mounted) return null;
    return context is StatefulElement && context.state is EditableTextState
        ? context.state as EditableTextState
        : context.findAncestorStateOfType<EditableTextState>();
  }

  EditMenuTarget _target(FocusNode? focus) {
    final context = focus?.context;
    if (context == null || !context.mounted) return EditMenuTarget.none;
    if (_editable(focus) != null) {
      return EditMenuTarget.textField;
    }
    return TerminalEditActions.forFocus(focus) == null
        ? EditMenuTarget.none
        : EditMenuTarget.terminal;
  }

  void _focusChanged() {
    if (!_windows || !mounted) return;
    final focus = FocusManager.instance.primaryFocus;
    // Menu buttons and overlay rows temporarily own focus. Only that chrome
    // may retain the previous editor; another field, dialog or pane replaces it.
    if (focus?.context?.findAncestorWidgetOfExactType<_MenuFocusRegion>() !=
        null) {
      return;
    }
    setState(
      () => _editFocus = _target(focus) == EditMenuTarget.none ? null : focus,
    );
  }

  SwarmMenuState get _state => widget.state ?? swarmMenuBus.state;

  @override
  void initState() {
    super.initState();
    _state.addListener(_changed);
    _editFocus = FocusManager.instance.primaryFocus;
    FocusManager.instance.addListener(_focusChanged);
  }

  @override
  void dispose() {
    for (final release in _nativeMenuReleases.values) {
      release();
    }
    _nativeMenuReleases.clear();
    _state.removeListener(_changed);
    FocusManager.instance.removeListener(_focusChanged);
    _editFocus = null;
    super.dispose();
  }

  void _changed() {
    if (mounted) setState(() {});
  }

  /// The bar's panels size to the window, not to [AppControl.menuMaxHeight] —
  /// a History menu a row or two over the token drew a scrollbar for entries
  /// the screen had every room to draw. The panels open downward from a strip
  /// at the top, so the room they have is the window minus the strip itself
  /// and a margin for the screen edge; past that a menu really does scroll.
  MenuStyle get _panelStyle {
    final height = MediaQuery.sizeOf(context).height;
    // The compact panel hangs off a button inside the 40px tab strip, so that
    // is the air it must keep above itself; 36 is the strip it replaced, which
    // is not the row it opens from.
    return grid.AppMenu.style(
      maxHeight: height - (widget.compact ? 40 : 36) - 24,
    );
  }

  /// The compact panel's open tab.
  String _compactTab = 'Harness';

  /// What a compact row is when it has nothing to offer: no disabled rows and
  /// no "nothing here" lines in a menu someone opens to act.
  static const Widget _absent = SizedBox.shrink();

  /// [rows] as a compact panel draws them: rows that aren't offered gone, a
  /// heading gone with its rows, and a divider only between two groups.
  List<Widget> _tidy(List<Widget> rows) {
    final groups = <List<Widget>>[[]];
    for (final row in rows) {
      if (row is AppMenuDivider) {
        groups.add([]);
      } else if (!identical(row, _absent)) {
        groups.last.add(row);
      }
    }
    final kept = groups
        .where((group) => group.any((row) => row is! _MenuLabelRow))
        .toList();
    return [
      for (final (index, group) in kept.indexed) ...[
        if (index > 0) const AppMenuDivider(),
        ...group,
      ],
    ];
  }

  @override
  Widget build(BuildContext context) {
    if (widget.compact) return _buildCompact(context);
    // RuntimePlatform: false in a browser, where `dart:io` Platform throws.
    //
    // Linux only. On GNOME this strip IS the title bar. On Windows it was a
    // second bar under the OS caption, and those commands moved into the tab
    // strip's ☰ (desktop/design/windows-app-menu.md).
    final visible = widget.visible ?? (RuntimePlatform.isLinux && !kUnderTest);
    if (!visible) return const SizedBox.shrink();
    grid.AppTheme.watch(context);
    // The full set of menus outgrows a narrow window; a menubar that scrolls
    // beats one that clips its last menus into nothing.
    final menus = ScrollConfiguration(
      behavior: ScrollConfiguration.of(context).copyWith(scrollbars: false),
      child: SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        padding: const EdgeInsets.symmetric(horizontal: 6),
        child: Row(
          children: [
            _menu('Harness', _buildHarnessMenu()),
            _menu('File', _buildFileMenu()),
            _menu('Edit', _buildEditMenu()),
            _menu('View', _buildViewMenu(), onOpen: _readFullScreen),
            _menu('History', _buildHistoryMenu()),
            _menu('Window', _buildWindowMenu()),
            _menu('Help', _buildHelpMenu()),
          ],
        ),
      ),
    );
    final decoration = BoxDecoration(
      color: grid.AppPalette.panelBg,
      border: Border(bottom: BorderSide(color: grid.AppGlass.hair)),
    );
    // Under a window manager's caption, or a tiling compositor's none, the
    // bar is a strip of menus across the window, left-aligned where a menu bar
    // sits; the shell's Column would otherwise centre one only as wide as its
    // menus.
    if (LinuxTitleBar.current != LinuxTitleBar.flutter) {
      return Container(
        width: double.infinity,
        height: 30,
        alignment: Alignment.centerLeft,
        decoration: decoration,
        child: menus,
      );
    }
    // Where nothing else draws a caption (GNOME), the bar IS the title bar,
    // one row: the menus; the space after them, which drags the window as a
    // caption would; the workspace's search, notifications and Store; and the
    // window's own buttons.
    return Container(
      width: double.infinity,
      height: 36,
      decoration: decoration,
      child: Row(
        children: [
          // The menus sit over the drag area rather than beside it, so the
          // area takes whatever they leave and the controls after it reach the
          // right edge; a loose Flexible would keep its unused share instead.
          // Nothing is drawn inside the area itself, so its double-click to
          // maximize holds up no control (the 300ms wait at WindowDragArea).
          Expanded(
            child: Stack(
              children: [
                const Positioned.fill(
                  child: DragToMoveArea(child: SizedBox.expand()),
                ),
                Align(alignment: Alignment.centerLeft, child: menus),
              ],
            ),
          ),
          // The workspace's controls are built for the tab strip, inside its
          // Material; up here they are above it, and the Store's label would
          // fall back to Flutter's yellow-underlined "no text style" warning.
          Material(
            type: MaterialType.transparency,
            child: ListenableBuilder(
              listenable: linuxTitleBarActions,
              builder: (context, _) =>
                  linuxTitleBarActions.builder?.call(context) ??
                  const SizedBox.shrink(),
            ),
          ),
          const _WindowButtons(),
        ],
      ),
    );
  }

  /// The compact bar: one menu button that opens one panel, the sections as
  /// tabs across its top and the open tab's rows under them. A click changes
  /// the tab. Window has no tab here: the caption's own buttons are its rows.
  Widget _buildCompact(BuildContext context) {
    // Somebody must own the app actions: the host's handler, or the shell's
    // sink. Without either the panel would open onto rows that do nothing.
    assert(
      widget.onAction != null || appMenuActionSink != null,
      'InWindowMenuBar(compact: true) needs onAction or appMenuActionSink',
    );
    grid.AppTheme.watch(context);
    final controller = _controllers.putIfAbsent('app-menu', MenuController.new);
    final isOpen = identical(_openMenu, controller);
    final sections = <(String, List<Widget>)>[
      ('Harness', _buildHarnessMenu()),
      ('File', _buildFileMenu()),
      ('Edit', _buildEditMenu()),
      // View reads the window's full-screen state as it opens, as the strip does.
      ('View', _buildViewMenu()),
      ('History', _buildHistoryMenu()),
      ('Help', _buildHelpMenu()),
    ];
    final tabs = [
      for (final (label, rows) in sections)
        if (_tidy(rows) case final shown when shown.isNotEmpty) (label, shown),
    ];
    final open =
        tabs.where((tab) => tab.$1 == _compactTab).firstOrNull ?? tabs.first;
    return _menuFocusRegion(
      AppDropdown(
        controller: controller,
        // The tabs' row and the longest rows' labels and hints, both whole.
        width: math.min(420, MediaQuery.sizeOf(context).width - 24),
        // The window less the tab strip it hangs from and a margin.
        maxHeight: MediaQuery.sizeOf(context).height - 40 - 24,
        consumeOutsideTap: false,
        searchScope: open.$1,
        onOpen: () {
          setState(() => _openMenu = controller);
          _readFullScreen();
        },
        onClose: () {
          if (identical(_openMenu, controller)) {
            setState(() => _openMenu = null);
          }
        },
        // The panel takes focus as it opens, so Escape and the menu keys
        // reach MenuAnchor's own bindings with the pointer never having left
        // the button. Without this the panel opened with focus on the button
        // and Escape did nothing.
        header: _menuFocusRegion(
          Focus(
            autofocus: true,
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Padding(
                  padding: const EdgeInsets.fromLTRB(6, 1, 6, 1),
                  child: Wrap(
                    spacing: 2,
                    runSpacing: 2,
                    children: [
                      for (final (label, _) in tabs)
                        AppTabPill(
                          tapKey: Key(
                            'app-menu-section-${label.toLowerCase()}',
                          ),
                          label: label,
                          selected: label == open.$1,
                          onTap: () => setState(() => _compactTab = label),
                        ),
                    ],
                  ),
                ),
                const AppMenuDivider(),
              ],
            ),
          ),
        ),
        children: [for (final row in open.$2) _menuFocusRegion(row)],
        // A plain glyph with no rim and no capsule: the same quiet icon the
        // opposite end of this row uses, on the 32-point target the icon
        // system gives an independently clickable control. The TextButton this
        // replaced inherited the app's capsule button style, so the button read
        // as a bordered pill sitting in the tab strip.
        child: AppIconButton(
          key: const Key('app-menu-button'),
          icon: AppIcons.galleryVerticalEnd,
          tooltip: 'Menu',
          selected: isOpen,
          onPressed: () {
            // Read at press time: the button does not rebuild between a panel
            // closing and the click that reopens it.
            final wasOpen = controller.isOpen;
            _closeAll();
            if (!wasOpen) controller.open();
          },
        ),
      ),
    );
  }

  // ---------------------------------------------------------------------------
  // The menus. Row for row the macOS bar: the application menu's additions
  // (MainFlutterWindow.swift), File and History (SwarmTitlebar.swift), and the
  // stock menus' rows that reach Dart.
  // ---------------------------------------------------------------------------

  List<Widget> _buildHarnessMenu() {
    return [
      _appRow(
        key: 'menu-bar-about',
        icon: AppIcons.info,
        label: 'About Harness',
        action: 'showAbout',
      ),
      const AppMenuDivider(),
      _swarmRow(
        key: 'menu-bar-customize',
        icon: AppIcons.palette,
        label: 'Appearance…',
        action: 'customize',
      ),
      if (_state.enabled)
        _swarmRow(
          key: 'menu-bar-settings',
          icon: AppIcons.settings,
          label: 'Settings…',
          action: 'settings',
        )
      else
        _appRow(
          key: 'menu-bar-settings',
          icon: AppIcons.settings,
          label: 'Settings…',
          action: 'settings',
        ),
      const AppMenuDivider(),
      _appRow(
        key: 'menu-bar-shortcuts',
        icon: AppIcons.keyboard,
        label: 'Keyboard Shortcuts…',
        action: 'showShortcuts',
      ),
      _appRow(
        key: 'menu-bar-check-for-updates',
        icon: AppIcons.refreshCw,
        label: 'Check for Updates…',
        action: 'checkForUpdates',
      ),
      const AppMenuDivider(),
      // The Quit row the Mac's application menu carries. The app's exit
      // lifecycle (the pane-arrangement flush in didRequestAppExit) runs on
      // the way out: through window_manager on Linux, and through the runner
      // on Windows, where closing the window only hides it to the tray.
      _plainRow(
        key: 'menu-bar-quit',
        label: 'Quit Harness',
        onTap:
            widget.onQuit ??
            (RuntimePlatform.isWindows ? quitHarness : windowManager.close),
      ),
    ];
  }

  /// SwarmTitlebar.swift's File menu, in its three groups: the harness, the
  /// tab, the pane. New Terminal stays off it there too; its shortcut is the
  /// way in.
  List<Widget> _buildFileMenu() {
    final state = _state;
    return [
      _swarmRow(
        key: 'menu-bar-new-harness',
        icon: AppIcons.plus,
        label: 'New Harness',
        action: 'newAgent',
      ),
      _swarmRow(
        key: 'menu-bar-open-harness',
        icon: AppIcons.folderOpen,
        label: 'Open Harness',
        action: 'sessions',
      ),
      _swarmRow(
        key: 'menu-bar-open-project',
        icon: AppIcons.folderOpen,
        label: 'Open Project',
        action: 'addAgent',
      ),
      _swarmRow(
        key: 'menu-bar-clone-agent',
        icon: AppIcons.copyPlus,
        label: 'Clone Harness',
        action: 'cloneAgent',
        enabled: widget.compact ? _state.enabled && _state.canFind : null,
      ),
      _swarmRow(
        key: 'menu-bar-restart-agent',
        icon: AppIcons.rotateCw,
        label: 'Restart Harness',
        action: 'restartAgent',
        enabled: _paneAction('restartAgent'),
      ),
      _swarmRow(
        key: 'menu-bar-share-agent',
        icon: AppIcons.share,
        label: 'Share Harness',
        action: 'shareAgent',
        enabled: _paneAction('shareAgent'),
      ),
      // Make Leader / Remove Leader for the focused harness, as the Mac's File
      // menu: shown only where the pane can take it.
      if (_state.paneActions['toggleLeader'] == true)
        _swarmRow(
          key: 'menu-bar-toggle-leader',
          icon: AppIcons.users,
          label: _state.leaderAction == 'remove'
              ? 'Remove Leader'
              : 'Make Leader',
          action: 'toggleLeader',
          enabled: _paneAction('toggleLeader'),
        ),
      const AppMenuDivider(),
      _swarmRow(
        key: 'menu-bar-new-tab',
        icon: AppIcons.squarePlus,
        label: 'New Tab',
        action: 'new',
      ),
      _swarmRow(
        key: 'menu-bar-rename-tab',
        icon: AppIcons.pencil,
        label: 'Rename Tab',
        action: 'renameActive',
      ),
      _swarmRow(
        key: 'menu-bar-close-tab',
        icon: AppIcons.close,
        label: 'Close Tab',
        action: 'closeActive',
      ),
      // Sharing the active tab with other accounts (1c), by role, as the
      // native File menu offers it: Invite People for an unshared tab or one
      // this account shares; Stop Sharing Tab and Move Here for its owner;
      // Leave Tab for a member. File's titles are plain, as on the Mac.
      if (state.tabShareActions['invitePeople'] == true)
        _swarmRow(
          key: 'menu-bar-invite-people',
          icon: AppIcons.users,
          label: 'Invite People',
          action: 'invitePeople',
        ),
      // The active tab's Agent Messages log. Whether agents may message is the
      // account's (Settings ▸ Experimental), not a tab's, so there is no on/off
      // row here.
      _swarmRow(
        key: 'menu-bar-show-agent-messages',
        icon: AppIcons.messageSquareText,
        label: 'Show Agent Messages',
        action: 'showAgentMessages',
        enabled: state.enabled && state.canShowAgentMessages,
      ),
      if (state.tabShareActions['stopSharingTab'] == true)
        _swarmRow(
          key: 'menu-bar-stop-sharing-tab',
          icon: AppIcons.unlink,
          label: 'Stop Sharing Tab',
          action: 'stopSharingTab',
        ),
      if (state.tabShareActions['moveTabHere'] == true)
        _swarmRow(
          key: 'menu-bar-move-tab-here',
          icon: AppIcons.laptop,
          label: 'Move Here',
          action: 'moveTabHere',
        ),
      if (state.tabShareActions['leaveTab'] == true)
        _swarmRow(
          key: 'menu-bar-leave-tab',
          icon: AppIcons.logOut,
          label: 'Leave Tab',
          action: 'leaveTab',
        ),
      const AppMenuDivider(),
      _swarmRow(
        key: 'menu-bar-split-right',
        leading: const AppPaneIcon(AppPaneSymbol.splitRight, size: 16),
        label: 'Split Right',
        action: 'splitRight',
        enabled: state.enabled && state.canFind,
      ),
      _swarmRow(
        key: 'menu-bar-split-down',
        leading: const AppPaneIcon(AppPaneSymbol.splitDown, size: 16),
        label: 'Split Down',
        action: 'splitDown',
        enabled: state.enabled && state.canFind,
      ),
      _swarmRow(
        key: 'menu-bar-zoom-pane',
        leading: const AppPaneIcon(AppPaneSymbol.zoom, size: 16),
        label: 'Zoom Pane',
        action: 'zoomPane',
        enabled: state.enabled && state.canFind,
      ),
      _swarmRow(
        key: 'menu-bar-move-pane',
        icon: AppIcons.arrowRightLeft,
        label: 'Move Pane to Tab',
        action: 'movePaneToTab',
        enabled: state.enabled && state.canFind,
      ),
      _swarmRow(
        key: 'menu-bar-close-pane',
        icon: AppIcons.close,
        label: 'Close Pane',
        action: 'closePane',
        enabled: state.enabled && state.canClosePane,
      ),
    ];
  }

  /// Windows exposes editing roles using the focused editor's own actions.
  /// Linux keeps the terminal's Find rows and Search Commands, as on macOS.
  List<Widget> _buildEditMenu() {
    final state = _state;
    return [
      if (_windows) ...[
        _editRow(
          'cut',
          'Cut',
          'Ctrl+X',
          const CopySelectionTextIntent.cut(SelectionChangedCause.keyboard),
        ),
        _editRow('copy', 'Copy', 'Ctrl+C', CopySelectionTextIntent.copy),
        _editRow(
          'paste',
          'Paste',
          'Ctrl+V',
          const PasteTextIntent(SelectionChangedCause.keyboard),
        ),
        _editRow(
          'select-all',
          'Select All',
          _target(_editFocus) == EditMenuTarget.terminal
              ? 'Ctrl+Shift+A'
              : 'Ctrl+A',
          const SelectAllTextIntent(SelectionChangedCause.keyboard),
        ),
        const AppMenuDivider(),
      ],
      _swarmRow(
        key: 'menu-bar-find-terminal',
        label: 'Find in Terminal…',
        action: 'findTerminal',
        enabled: state.enabled && state.canFind,
      ),
      _swarmRow(
        key: 'menu-bar-find-next',
        label: 'Find Next',
        action: 'findNext',
        enabled: state.enabled && state.canFind,
      ),
      _swarmRow(
        key: 'menu-bar-find-previous',
        label: 'Find Previous',
        action: 'findPrevious',
        enabled: state.enabled && state.canFind,
      ),
      const AppMenuDivider(),
      _swarmRow(
        key: 'menu-bar-commands',
        icon: AppIcons.command,
        label: 'Search Commands…',
        action: 'commands',
      ),
    ];
  }

  Widget _editRow(String command, String label, String hint, Intent intent) {
    final target = _target(_editFocus);
    final enabled =
        target != EditMenuTarget.none &&
        (command != 'cut' || target == EditMenuTarget.textField);
    if (!enabled) {
      return KeyedSubtree(key: Key('menu-bar-$command'), child: _label(label));
    }
    return AppMenuItem(
      key: Key('menu-bar-$command'),
      label: label,
      trailing: Text(
        hint,
        style: grid.AppType.monoLabel(color: grid.AppPalette.textFaint),
      ),
      onPressed: () {
        final focus = _editFocus;
        final current = _target(focus);
        final field = _editable(focus);
        final value = field?.widget.controller.value;
        _closeAll();
        if (current == EditMenuTarget.none) {
          _editFocus = null;
          return;
        }
        if (current == EditMenuTarget.terminal && command == 'cut') return;
        final context = focus!.context!;
        focus.requestFocus();
        // Windows selects the whole field when keyboard focus returns. Apply
        // that focus transition before invoking an async Paste, then keep the
        // selection the user had when they entered the menu.
        FocusManager.instance.applyFocusChangesIfNeeded();
        if (!context.mounted || _target(focus) == EditMenuTarget.none) {
          _editFocus = null;
          return;
        }
        if (field != null &&
            field.mounted &&
            field.widget.controller.text == value!.text) {
          field.widget.controller.selection = value.selection;
        }
        final terminal = TerminalEditActions.forFocus(focus);
        if (terminal != null && command == 'copy') {
          terminal.copy();
        } else if (terminal != null && command == 'paste') {
          terminal.paste();
        } else if (command == 'paste' &&
            KeymapComposer.forFocus(focus)?.paste != null) {
          KeymapComposer.forFocus(focus)!.paste!();
        } else {
          // Select All uses xterm's own action, just as its keyboard shortcut.
          Actions.invoke(context, intent);
        }
      },
    );
  }

  /// MainFlutterWindow.swift's rows before Full Screen, SwarmTitlebar.swift's
  /// after it.
  List<Widget> _buildViewMenu() {
    return [
      _appRow(
        key: 'menu-bar-layout',
        icon: AppIcons.layoutGrid,
        label: 'Layout…',
        action: 'showLayout',
      ),
      const AppMenuDivider(),
      _appRow(
        key: 'menu-bar-reset-font-size',
        icon: AppIcons.type,
        label: 'Default Font Size',
        action: 'resetTerminalFontSize',
      ),
      _appRow(
        key: 'menu-bar-bigger-font',
        icon: AppIcons.aArrowUp,
        label: 'Bigger',
        action: 'increaseTerminalFontSize',
      ),
      _appRow(
        key: 'menu-bar-smaller-font',
        icon: AppIcons.aArrowDown,
        label: 'Smaller',
        action: 'decreaseTerminalFontSize',
      ),
      const AppMenuDivider(),
      // AppKit's stock Full Screen row, reached through window_manager, and
      // named for what it will do the way AppKit names it.
      _plainRow(
        key: 'menu-bar-full-screen',
        label: _fullScreen ? 'Exit Full Screen' : 'Enter Full Screen',
        onTap: () async {
          await windowManager.setFullScreen(
            !await windowManager.isFullScreen(),
          );
        },
      ),
      // Places the compact menu leaves out: the status bar, the sidebar's
      // Activity and Manage are each already one click away.
      if (!widget.compact) ...[
        const AppMenuDivider(),
        _swarmRow(
          key: 'menu-bar-notifications',
          icon: AppIcons.bell,
          label: 'Harnesses Needing Input…',
          action: 'notifications',
        ),
        _swarmRow(
          key: 'menu-bar-machines',
          icon: AppIcons.server,
          label: 'Machines',
          action: 'machineList',
        ),
        _swarmRow(
          key: 'menu-bar-models',
          icon: AppIcons.cpu,
          label: 'Models',
          action: 'models',
        ),
        _swarmRow(
          key: 'menu-bar-machine-monitor',
          icon: AppIcons.activity,
          label: 'Machine Monitor',
          action: 'manageMachines',
        ),
      ],
      const AppMenuDivider(),
      _swarmRow(
        key: 'menu-bar-toggle-viewer',
        label: 'Toggle Viewer',
        action: 'toggleViewer',
        enabled: _paneAction('toggleViewer'),
      ),
      _swarmRow(
        key: 'menu-bar-toggle-composer',
        label: 'Toggle Message Composer',
        action: 'toggleComposer',
        enabled: _paneAction('toggleComposer'),
      ),
      // The active tab's Tab Activity sidebar, as the Mac's View menu: shown
      // only where the workspace's toggle acts, titled by whether it is open.
      if (_state.canShowTabActivity)
        _swarmRow(
          key: 'menu-bar-toggle-tab-activity',
          icon: AppIcons.panelLeft,
          label: _state.tabActivityOpen
              ? 'Hide Tab Activity'
              : 'Show Tab Activity',
          action: 'toggleTabActivity',
        ),
    ];
  }

  /// validateMenuItem's rule for the per-pane rows: the app takes actions,
  /// and the focused pane can take this one.
  bool _paneAction(String action) =>
      _state.enabled && _state.paneActions[action] == true;

  bool _fullScreen = false;

  Future<void> _readFullScreen() async {
    // No test host has a window to ask; a real one always does.
    if (kUnderTest) return;
    final full = await windowManager.isFullScreen();
    if (mounted && full != _fullScreen) setState(() => _fullScreen = full);
  }

  List<Widget> _buildHistoryMenu() {
    final state = _state;
    final closed = state.closedHistory.take(10).toList();
    final visited = state.history.take(15).toList();
    return [
      _swarmRow(
        key: 'menu-bar-history-back',
        label: 'Back',
        action: 'historyBack',
        enabled: state.enabled && state.canGoBack,
      ),
      _swarmRow(
        key: 'menu-bar-history-forward',
        label: 'Forward',
        action: 'historyForward',
        enabled: state.enabled && state.canGoForward,
      ),
      // No default chord here: ⌘⇧T is New Terminal now. The same row, the
      // same missing shortcut, as the native menu.
      _swarmRow(
        key: 'menu-bar-reopen-last',
        label: 'Reopen Closed Tab or Pane',
        action: 'reopen',
        enabled: state.enabled && state.canReopen,
      ),
      const AppMenuDivider(),
      _header('Recently Closed'),
      for (final entry in closed)
        _swarmRow(
          key: 'menu-bar-closed-${entry.id}',
          label: _entryTitle(entry),
          note: entry.machineName.isEmpty ? null : entry.machineName,
          leading: _engineLeading(entry.engine, entry.iconAsset),
          action: 'reopenHistory',
          args: {'id': entry.id},
          enabled: state.enabled && entry.canReopen,
        ),
      if (closed.isEmpty) _label('No Recently Closed Tabs or Panes'),
      const AppMenuDivider(),
      _header('Recently Visited'),
      for (final entry in visited)
        _swarmRow(
          key: 'menu-bar-visited-${entry.id}',
          label: _entryTitle(entry),
          note: entry.machineName.isEmpty ? null : entry.machineName,
          leading: _engineLeading(entry.engine, entry.iconAsset),
          action: 'historyDestination',
          args: {'id': entry.id},
          enabled: state.enabled,
          selected: entry.current,
        ),
      if (visited.isEmpty) _label('No Recent Visits'),
      const AppMenuDivider(),
      _swarmRow(
        key: 'menu-bar-show-history',
        label: 'Show Full History',
        action: 'showHistory',
      ),
    ];
  }

  /// The two window rows this app can act on itself. The Mac's Window menu is
  /// AppKit's own; the same two belong to window_manager here.
  List<Widget> _buildWindowMenu() {
    return [
      _plainRow(
        key: 'menu-bar-minimize',
        label: 'Minimize',
        onTap: () => windowManager.minimize(),
      ),
      _plainRow(
        key: 'menu-bar-zoom',
        label: 'Zoom',
        onTap: () async {
          if (await windowManager.isMaximized()) {
            await windowManager.unmaximize();
          } else {
            await windowManager.maximize();
          }
        },
      ),
    ];
  }

  List<Widget> _buildHelpMenu() {
    return [
      // The first-run tour's slides, again (RootShell shows them).
      _appRow(
        key: 'menu-bar-welcome-tour',
        icon: AppIcons.presentation,
        label: 'Welcome Tour',
        action: 'welcomeTour',
      ),
      // Quick Start is a keymap command on macOS too: the Help row sends it
      // over the swarm channel as `keymapCommand`.
      _swarmRow(
        key: 'menu-bar-quick-start',
        icon: AppIcons.rocket,
        label: 'Quick Start',
        action: 'keymapCommand',
        args: const {'command': 'keyboard.quick_start'},
        hintAction: 'keyboard.quick_start',
      ),
      _appRow(
        key: 'menu-bar-keyboard-practice',
        icon: AppIcons.keyboard,
        label: 'Keyboard Practice',
        action: 'keyboardPractice',
      ),
      const AppMenuDivider(),
      _appRow(
        key: 'menu-bar-export-logs',
        icon: AppIcons.fileDown,
        label: 'Export Logs…',
        action: 'exportLogs',
      ),
    ];
  }

  // ---------------------------------------------------------------------------
  // Rows and panels.
  // ---------------------------------------------------------------------------

  /// A row that dispatches into the swarm bus — the same contract a native
  /// menu on macOS delivers with. [swarm] false sends an app-menu action to
  /// [InWindowMenuBar.onAction] instead (View's layout row lives on the other
  /// channel, as it does on the Mac).
  Widget _swarmRow({
    required String key,
    required String label,
    required String action,
    Map<String, Object?>? args,
    IconData? icon,
    String? note,
    Widget? leading,
    bool? enabled,
    bool selected = false,
    bool danger = false,
    bool swarm = true,
    String? hintAction,
  }) {
    // Every action row takes `actionsEnabled` from the state, the way the
    // native menu's validateMenuItem does; a row that passes its own flag
    // means BOTH must hold.
    if (!(enabled ?? _state.enabled)) {
      return widget.compact ? _absent : _label(label, note: note);
    }
    return AppMenuItem(
      key: Key(key),
      icon: icon,
      label: label,
      note: note,
      leading: leading,
      trailing: _hint(hintAction ?? action),
      selected: selected,
      danger: danger,
      onPressed: () {
        _closeAll();
        if (swarm) {
          swarmMenuBus.receive(MethodCall(action, args));
        } else {
          (widget.onAction ?? appMenuActionSink)?.call(action);
        }
      },
    );
  }

  /// A row on the app-menu bus — the commands MainFlutterWindow.swift installs
  /// into the application menu on macOS.
  Widget _appRow({
    required String key,
    required String label,
    required String action,
    IconData? icon,
  }) {
    return AppMenuItem(
      key: Key(key),
      icon: icon,
      label: label,
      trailing: _hint(action),
      onPressed: () {
        _closeAll();
        (widget.onAction ?? appMenuActionSink)?.call(action);
      },
    );
  }

  Widget _plainRow({
    required String key,
    required String label,
    required VoidCallback onTap,
  }) {
    return AppMenuItem(
      key: Key(key),
      label: label,
      onPressed: () {
        _closeAll();
        onTap();
      },
    );
  }

  Widget _menu(String label, List<Widget> children, {VoidCallback? onOpen}) {
    final controller = _controllers.putIfAbsent(label, MenuController.new);
    final isOpen = identical(_openMenu, controller);
    return _menuFocusRegion(
      MenuAnchor(
        controller: controller,
        style: _panelStyle,
        onOpen: () {
          _nativeMenuReleases.putIfAbsent(
            controller,
            () => registerTransientMenu(controller.close),
          );
          setState(() => _openMenu = controller);
          onOpen?.call();
        },
        onClose: () {
          _nativeMenuReleases.remove(controller)?.call();
          if (identical(_openMenu, controller)) {
            setState(() => _openMenu = null);
          }
        },
        menuChildren: [for (final child in children) _menuFocusRegion(child)],
        child: TextButton(
          key: Key('menu-bar-${label.toLowerCase()}'),
          onPressed: () {
            // Read at press time, not from the build's capture: the button does
            // not rebuild between a menu closing and the click that reopens it.
            final wasOpen = controller.isOpen;
            _closeAll();
            if (!wasOpen) controller.open();
          },
          style: TextButton.styleFrom(
            foregroundColor: isOpen
                ? grid.AppPalette.textPrimary
                : grid.AppPalette.textSecondary,
            padding: const EdgeInsets.symmetric(horizontal: 10),
            minimumSize: const Size(0, 28),
            shape: const RoundedRectangleBorder(),
            textStyle: const TextStyle(
              fontSize: 12.5,
              fontWeight: FontWeight.w500,
            ),
          ),
          child: Text(label),
        ),
      ),
    );
  }

  Widget _menuFocusRegion(Widget child) => _windows
      ? TextFieldTapRegion(child: _MenuFocusRegion(child: child))
      : child;

  /// The keymap's chord for [action], set quietly at the row's end where a
  /// native menu draws its key equivalent.
  Widget? _hint(String action) {
    final hint = _state.hints[action];
    if (hint == null) return null;
    return Text(
      hint,
      style: grid.AppType.monoLabel(color: grid.AppPalette.textFaint),
    );
  }

  void _closeAll() {
    for (final controller in _controllers.values) {
      if (controller.isOpen) controller.close();
    }
  }

  Widget? _engineLeading(String? engine, String? iconAsset) {
    final asset =
        iconAsset ?? (engine == null ? null : engineIdentity(engine).asset);
    if (asset == null) return null;
    return Image.asset(
      asset,
      width: 16,
      height: 16,
      errorBuilder: (context, error, stackTrace) => const SizedBox.shrink(),
    );
  }

  /// Swift trims a long tab title to head…tail at 76 characters; the same
  /// shape keeps a wide History menu from pushing the panel wide.
  String _entryTitle(SwarmMenuEntry entry) {
    final title = entry.title;
    if (title.length <= 76) return title;
    return '${title.substring(0, 48)}…${title.substring(title.length - 24)}';
  }

  // A section heading — the small quiet line AppKit's section headers draw.
  Widget _header(String text) =>
      _MenuLabelRow(text, color: grid.AppPalette.textFaint, fontSize: 11.5);

  // A disabled row: an empty state, a provider with no reading behind it, a
  // command the current pane cannot take.
  Widget _label(String text, {String? note, bool faint = false}) =>
      widget.compact ? _absent : _MenuLabelRow(text, note: note, faint: faint);
}

/// Marks both the strip and its overlay, which is outside the strip's tree.
class _MenuFocusRegion extends InheritedWidget {
  const _MenuFocusRegion({required super.child});

  @override
  bool updateShouldNotify(_MenuFocusRegion oldWidget) => false;
}

/// A non-interactive menu row, matched to [AppMenuItem]'s metrics so a
/// disabled row sits where an enabled one would.
class _MenuLabelRow extends StatelessWidget {
  const _MenuLabelRow(
    this.label, {
    this.note,
    this.faint = false,
    this.color,
    this.fontSize,
  });

  final String label;
  final String? note;
  final bool faint;
  final Color? color;
  final double? fontSize;

  @override
  Widget build(BuildContext context) {
    grid.AppTheme.watch(context);
    final metrics = AppMenuRowMetrics.compact;
    final ink = faint
        ? grid.AppPalette.textFaint
        : grid.AppPalette.textSecondary;
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1),
      child: Padding(
        padding: metrics.padding,
        child: Row(
          children: [
            SizedBox(width: metrics.iconSize + 9),
            Flexible(
              child: Text(
                label,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(
                  color: color ?? ink,
                  fontFamily: grid.AppFont.sans,
                  fontFamilyFallback: grid.AppFont.sansFallback,
                  fontSize: fontSize ?? metrics.fontSize,
                  height: 1.2,
                  fontWeight: grid.AppFont.medium,
                ),
              ),
            ),
            if (note != null) ...[
              const SizedBox(width: 8),
              Flexible(
                child: Text(
                  note!,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    color: grid.AppPalette.textFaint,
                    fontFamily: grid.AppFont.sans,
                    fontFamilyFallback: grid.AppFont.sansFallback,
                    fontSize: metrics.noteSize,
                    height: 1.2,
                  ),
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

/// Minimize, maximize and close, for a window no manager draws a caption on
/// ([LinuxTitleBar.flutter]). GNOME's own order and shapes: the close button
/// last, a square that becomes two when the window already fills the screen.
class _WindowButtons extends StatefulWidget {
  const _WindowButtons();

  @override
  State<_WindowButtons> createState() => _WindowButtonsState();
}

class _WindowButtonsState extends State<_WindowButtons> with WindowListener {
  bool _maximized = false;

  @override
  void initState() {
    super.initState();
    windowManager.addListener(this);
    windowManager.isMaximized().then((value) {
      if (mounted) setState(() => _maximized = value);
    });
  }

  @override
  void dispose() {
    windowManager.removeListener(this);
    super.dispose();
  }

  @override
  void onWindowMaximize() => setState(() => _maximized = true);

  @override
  void onWindowUnmaximize() => setState(() => _maximized = false);

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(left: 6, right: 8),
    child: Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        _WindowButton(
          key: const ValueKey('linux-window-minimize'),
          tooltip: 'Minimize',
          icon: AppIcons.minus,
          onPressed: windowManager.minimize,
        ),
        _WindowButton(
          key: const ValueKey('linux-window-maximize'),
          tooltip: _maximized ? 'Restore' : 'Maximize',
          icon: _maximized ? AppIcons.copy : AppIcons.square,
          onPressed: () => _maximized
              ? windowManager.unmaximize()
              : windowManager.maximize(),
        ),
        _WindowButton(
          key: const ValueKey('linux-window-close'),
          tooltip: 'Close',
          icon: AppIcons.close,
          // Through window_manager, as Quit does, so the exit lifecycle runs.
          onPressed: windowManager.close,
        ),
      ],
    ),
  );
}

class _WindowButton extends StatelessWidget {
  const _WindowButton({
    super.key,
    required this.tooltip,
    required this.icon,
    required this.onPressed,
  });

  final String tooltip;
  final IconData icon;
  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(left: 6),
    child: Tooltip(
      message: tooltip,
      child: Material(
        color: grid.AppSurface.recess,
        shape: const CircleBorder(),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: onPressed,
          hoverColor: grid.AppSurface.recessHover,
          child: SizedBox(
            width: 24,
            height: 24,
            child: Icon(icon, size: 14, color: grid.AppPalette.textPrimary),
          ),
        ),
      ),
    ),
  );
}
