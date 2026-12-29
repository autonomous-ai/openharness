/// https://terminalguide.namepad.de/mouse/
enum MouseMode {
  none,

  clickOnly,

  upDownScroll(reportScroll: true),

  upDownScrollDrag(reportScroll: true, reportsDrags: true),

  upDownScrollMove(reportScroll: true, reportsDrags: true),
  ;

  const MouseMode({this.reportScroll = false, this.reportsDrags = false});

  final bool reportScroll;

  /// Whether the program asked to be told of the pointer moving with a button
  /// down (1002, 1003): a drag in its pane is then its own.
  final bool reportsDrags;
}

/// https://terminalguide.namepad.de/mouse/
enum MouseReportMode {
  /// The default mouse reporting mode where digits are encoded as bytes with
  /// `32 + code`. This mode has a range from 1 to 223.
  normal,

  /// When code < 96 this is the same as [normal], otherwise the `code + 32` is
  /// encoded as 2 bytes in UTF-8. This mode has a range from 1 to 2015.
  utf,

  /// In this mode the code are encoded as 10-based numbers. Tha range is
  /// unlimited.
  sgr,

  /// Similar to [sgr], the difference is that the button id is encoded as
  /// `32 + code`.
  urxvt,
}
