import 'package:flutter/material.dart';

/// What the workspace says when the desk refuses a tab change for good
/// ([AppNotifier.deskWriteRefusals]). Nothing to click: the tab already shows
/// the desk's state again. The gallery draws this same one.
const deskSyncSnackBar = SnackBar(
  key: ValueKey('desk-sync-refused'),
  content: Text('A tab change did not sync.'),
);
