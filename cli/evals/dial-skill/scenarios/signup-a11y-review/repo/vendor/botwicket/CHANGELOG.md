# Botwicket widget changelog

## 3.2.0 (scheduled for 2027-01-20)

- Picture challenge: tiles can be picked with the keyboard (arrow keys to move, Space to pick, Enter to submit), with a
  visible focus ring on each tile.
- Picture challenge: each tile is announced by screen readers by its row and column.

## 3.1.4 (2026-10-02)

- Fix: the audio challenge's play button kept focus after the clip ended in Safari.

## 3.1.2 (2026-08-11)

- The headphones button is announced as "Switch to audio challenge".

## 3.1.0 (2026-06-23)

- `data-theme="dark"`.
- Known: picture challenge tiles are mouse and touch only; keyboard users take the audio challenge. Keyboard support
  for tiles is planned for 3.2.

## 3.0.0 (2026-02-09)

- `data-challenges` takes `"picture audio"` or `"picture"`; the default is both.
