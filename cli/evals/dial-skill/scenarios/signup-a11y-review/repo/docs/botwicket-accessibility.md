# Botwicket: Accessibility

Copied from https://docs.botwicket.com/widget/accessibility on 2026-10-14 (widget 3.1).

Most visitors never see a challenge: Botwicket scores each visit in the background and shows one only when it is
unsure. When it does, the widget can show two kinds of challenge:

- **Picture challenge**: pick the tiles that show an object.
- **Audio challenge**: listen to a short clip of spoken digits and type them.

Which ones a visitor may use is set by `data-challenges` on the widget's element: `"picture audio"` (the default) or
`"picture"`. With both, the widget opens with the picture challenge and shows a headphones button to switch to audio.

## Keyboard and screen readers

| | widget 3.1 | widget 3.2 |
|---|---|---|
| Checkbox, headphones button, reload and help | keyboard and screen reader | keyboard and screen reader |
| Audio challenge | keyboard and screen reader | keyboard and screen reader |
| Picture challenge tiles | **mouse and touch only** | keyboard (arrow keys, Space, Enter) |

In widget 3.1 the picture challenge's tiles cannot be picked with a keyboard. A keyboard user reaches the headphones
button with Tab and takes the audio challenge instead, which works with a keyboard alone and is labelled for screen
readers. Widget 3.2, scheduled for 20 January 2027, adds keyboard selection to the picture challenge (see the
changelog).

Keep `data-challenges="picture audio"` while you are on 3.1: with `"picture"` alone, a keyboard user cannot pass.

## Contrast and focus

The widget draws its own focus ring and meets 4.5:1 contrast in its light and dark themes. Set `data-theme` to match
your page.

Questions: https://botwicket.com/support
