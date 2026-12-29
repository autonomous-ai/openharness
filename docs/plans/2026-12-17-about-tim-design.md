# Tim's About box in the style of Vim's boot screen (#5595)

Diego picked mockup B on 12-17. The boss asked for "TIM - Tmux IMproved", in the style of Vim's boot screen.

## Today

- macOS: AppKit's stock About panel (`MainFlutterWindow.swift` `showAbout`).
- Windows and Linux: Flutter's `showAboutDialog`, from the in-window menu's About Tim (`app_shell.dart` `'showAbout'`).

## The box: one on every platform

- **Size and colours:** a dark box, about 560×460: ground #121212, text #d0d0d0, title #f0f0f0 (bold), keys #6b8cff, copyright #9a9a9a.
- **Type:** `AppFont.mono` at 13 px on 20 px lines; the copyright at 11 px.
- **Layout:** everything centred; the four rows sit in a type / key / text grid. Contrast is 4.5:1 or better.
- **Lines, in order:**
  1. the app icon (`assets/app_icon.png`, 72 px);
  2. `TIM - Tmux IMproved`;
  3. `version <running version>` (`runningAppVersion()`);
  4. `by autonomous.ai`;
  5. `Tim runs your coding agents side by side`;
  6. `Your agents, your computer, your logins.`;
  7. the four rows;
  8. `© 2026 autonomous.ai. All rights reserved.`
- **The four rows, from the shortcut table:** `appShortcuts()`, mapped per platform, printed by `describeShortcut`. Each row is `type <keys> <text>`:

  | Action | Text |
  |---|---|
  | `newAgent` | for a new agent |
  | `newSwarm` | for a new tab |
  | `showLayout` | to change the layout |
  | `zoomPane` | to zoom a pane, or put it back |

- **Opening it:** `app_shell.dart` `'showAbout'` opens `showAboutTim`. macOS's About Tim sends `showAbout` on the menu channel instead of opening the stock panel.
- **Closing it:** like every app dialog, with its close control or Esc.

## Not in it

No other change to the menus, the Settings ▸ About section or the release.
